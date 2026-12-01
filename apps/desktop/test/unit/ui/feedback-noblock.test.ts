// Upstream e9ae38bb (owner 24.11.2026, "kein PC hat Vorrang, jeder PC ist gleich"; after a lost connection to the runtime
// the dock said "Not sent", could not be closed and "Send again" never connected), ported to Autark-Plus 27.11.2026: the
// feedback dock closes in every state, "Send again" shows only while a new try can go, a report that waits in the window
// goes out by itself later, and the desktop window never waits for a runtime that is away – it sends itself straight to
// the mailbox then. Plus difference: while the link to its runtime is open the window keeps the runtime route, so the
// report stays on the PC (Settings › Feedback, its number, Report issue → GitHub). The direct letter carries the AF-003
// kind like the runtime's. (src/ui/feedback: FeedbackPanel.tsx, outbox.ts, delivery.ts, direct.ts)
// Owns: these assertions. Never: a real mailbox, runtime or window.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RpcError } from '../../../src/ui/lib/rpc.ts';
import { canSendAgain, heldText, sendAgainFailedLine } from '../../../src/ui/feedback/delivery.ts';
import { DirectFailed, letterOf, sealWeb } from '../../../src/ui/feedback/direct.ts';
import { generateReceiverKeys, openReport } from '../../../src/runtime/feedback/seal.ts';
import { FLUSH_EVERY_MS, FeedbackOutbox, directRoute } from '../../../src/ui/feedback/outbox.ts';
import type { OutboxEntry, Outcome, ReportLine } from '../../../src/ui/feedback/outbox.ts';
import type { KeyValue } from '../../../src/ui/lib/take-store.ts';

const read = (file: string) => readFileSync(new URL(`../../../src/ui/feedback/${file}`, import.meta.url), 'utf8');

function entry(change: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientId: 'fc-lq3k9-0123456789abcdef01234567', at: 1_000_000, send: true, text: 'The sidebar flickers', where: { view: '#/chat/ch_1' },
    client: 'Autark 0.3.20 · Windows 11 · 1440×900 · en', audio: [], ...change,
  } as OutboxEntry;
}

function memoryKv(): KeyValue & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map, get: async (key) => map.get(key), set: async (key, value) => { map.set(key, value); }, remove: async (key) => { map.delete(key); },
    values: async (prefix) => [...map.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value),
  };
}

test('the dock\'s close arrow stands in every state – also after Send (held, not sent, filed) – and closes without losing the report', () => {
  const panel = read('FeedbackPanel.tsx');
  const doneDock = panel.slice(panel.indexOf('if (held || done) {'), panel.indexOf('const listening ='));
  assert.ok(doneDock.length > 100, 'the result dock was found');
  const arrow = doneDock.indexOf('class="icon-button feedback-close"');
  assert.ok(arrow >= 0, 'the result dock has the same arrow as the draft');
  assert.match(doneDock.slice(arrow, arrow + 250), /onClick=\{props\.onClose\}/);
  assert.ok(arrow < doneDock.indexOf('feedback-done'), 'before the line, where the draft has it');
  assert.doesNotMatch(doneDock.slice(arrow, arrow + 250), /disabled/, 'never disabled by a send on its way');
  const draftDock = panel.slice(panel.indexOf('const listening ='));
  const draftArrow = draftDock.indexOf('class="icon-button feedback-close"');
  assert.ok(draftArrow >= 0);
  assert.doesNotMatch(draftDock.slice(draftArrow, draftArrow + 250), /disabled/, 'nor while sending');
  assert.match(panel, /Owner 24\.11\.2026 \("kein PC hat Vorrang/, 'the file header says so');
});

test('"Send again" shows only while a new try can go: online, and no "Send again" of this result failed', () => {
  assert.equal(canSendAgain('local', true), true);
  assert.equal(canSendAgain('local', true, true), false, 'a failed one takes it away');
  assert.equal(canSendAgain('local', true, false, false), false, 'offline: nothing to try');
  assert.equal(canSendAgain('local', true, false, true), true, 'back online: it is there again');
  assert.equal(canSendAgain('sent', true), false);
  assert.equal(canSendAgain('local', undefined), false);
  const panel = read('FeedbackPanel.tsx');
  assert.match(panel, /canSendAgain\(report\.status, sending, againFailed, online\)/);
  assert.match(panel, /catch \(err\) \{\s*setAgainFailed\(true\);\s*setError\(sendAgainFailedLine\(err\)\);/, 'a failure hides the button and says why');
});

test('a failed "Send again" says the report goes by itself; a held report says where it waits', () => {
  for (const reason of ['offline', 'timeout', 'server']) {
    assert.equal(sendAgainFailedLine(new RpcError({ code: 'unavailable', message: 'x', details: { reason } })), 'Still not sent – it goes by itself when the connection is back.');
  }
  assert.equal(sendAgainFailedLine(new RpcError({ code: 'unavailable', message: 'The mailbox refused the report.', details: { reason: 'refused' } })), 'The mailbox refused the report.');
  assert.equal(heldText('window'), 'Saved in this window – it goes by itself as soon as there is a connection.');
});

test('the window flushes like a phone: no bridge condition on the online listener and the first flush, and every FLUSH_EVERY_MS', () => {
  const outbox = read('outbox.ts');
  assert.doesNotMatch(outbox, /bridge \? \{\}/, 'direct is not left to the runtime alone in the window');
  assert.match(outbox, /direct: directRoute\(/);
  assert.doesNotMatch(outbox, /!bridge\) window\.addEventListener/);
  assert.match(outbox, /window\.addEventListener\('online'/);
  assert.match(outbox, /setInterval\(\(\) => \{ void flushFeedback\(\); \}, FLUSH_EVERY_MS\)/);
  assert.doesNotMatch(outbox, /if \(online\(\) \|\| !bridge\) void flushFeedback\(\)/, 'the window flushes at start whether or not the runtime answers');
  assert.equal(FLUSH_EVERY_MS, 60_000);
});

test('Plus route: a phone or browser always seals itself; the window keeps its runtime while linked and seals itself when the link is away', async () => {
  const sealed: string[] = [];
  const send = async (e: OutboxEntry): Promise<ReportLine | null> => { sealed.push(e.clientId); return { id: e.clientId, status: 'sent', receiptId: e.clientId }; };
  let linked = true;
  const phone = directRoute(false, () => linked, send);
  const window = directRoute(true, () => linked, send);
  assert.equal((await phone(entry()))?.status, 'sent', 'a phone seals itself while linked too');
  assert.equal(await window(entry()), null, 'the window: its runtime files it (kept on the PC: Settings › Feedback, Report issue)');
  linked = false;
  assert.equal((await window(entry()))?.status, 'sent', 'the link is away: the window does not wait for it');
  assert.equal(sealed.length, 2);
});

test('the desktop window with its runtime away: Send goes straight to the mailbox, no runtime call, nothing waits for it', async () => {
  const runtime: string[] = [];
  const outbox = new FeedbackOutbox({
    kv: memoryKv(), now: () => 1_000_500, online: () => false,
    upload: async () => { runtime.push('upload'); return 'f'; },
    create: async () => { runtime.push('create'); throw new Error('no runtime'); },
    send: async () => { runtime.push('send'); throw new Error('no runtime'); },
    direct: directRoute(true, () => false, async (e) => ({ id: e.clientId, status: 'sent', receiptId: e.clientId })),
  });
  const outcome = await outbox.deliver(entry());
  assert.equal(outcome.kind, 'sent');
  assert.deepEqual(runtime, []);
});

test('a report that waits while the runtime is away and the internet is gone goes out by itself, quietly, once a try works – no runtime call', async () => {
  const kv = memoryKv();
  let internet = false;
  const runtime: string[] = [];
  const arrived: string[] = [];
  const outbox = new FeedbackOutbox({
    kv, now: () => 1_000_500, online: () => false, // the link to the company's runtime is dead throughout
    upload: async () => { runtime.push('upload'); return 'f'; },
    create: async () => { runtime.push('create'); throw new Error('no runtime'); },
    send: async () => { runtime.push('send'); throw new Error('no runtime'); },
    direct: directRoute(true, () => false, async (e) => {
      if (!internet) throw new DirectFailed('Feedback could not be sent right now; it goes by itself later.', false);
      arrived.push(e.clientId);
      return { id: e.clientId, status: 'sent', receiptId: e.clientId };
    }),
  });
  const report = entry();
  await outbox.put(report);
  assert.equal((await outbox.deliver(report)).kind, 'held');
  assert.equal(kv.map.size, 1, 'kept in the window');
  const outcomes: Outcome[] = [];
  const kinds = () => outcomes.map((outcome) => outcome.kind);
  await outbox.flush((outcome) => outcomes.push(outcome));
  assert.deepEqual(kinds(), [], 'still away: nothing said, nothing lost');
  internet = true;
  await outbox.flush((outcome) => outcomes.push(outcome)); // the interval / the online event
  assert.deepEqual(kinds(), ['sent']);
  assert.deepEqual(arrived, [report.clientId]);
  assert.deepEqual(runtime, [], 'the runtime was never asked');
  assert.equal(kv.map.size, 0);
});

test('a direct send that did not go and a later runtime try file the same report under the same clientId', async () => {
  const creates: string[] = [];
  let tries = 0;
  const outbox = new FeedbackOutbox({
    kv: null, now: () => 1_000_500, online: () => true,
    upload: async () => 'f',
    create: async (params) => { creates.push(params.clientId ?? ''); return { id: 'fb_1', status: 'local', text: params.text } as never; },
    send: async () => ({ id: 'fb_1', status: 'sent', receiptId: 'fc-lq3k9-0123456789abcdef01234567' }) as never,
    direct: async () => { tries += 1; throw new DirectFailed('Feedback could not be sent right now; it goes by itself later.', false); },
  });
  const report = entry();
  assert.equal((await outbox.deliver(report)).kind, 'sent');
  assert.equal(tries, 1);
  assert.deepEqual(creates, [report.clientId], 'the runtime files it under the id the mailbox letter has (409 there = it arrived)');
});

test('Plus AF-003: the letter a page seals itself carries the report\'s kind, like the runtime\'s; an older entry without one carries none', async () => {
  const keys = generateReceiverKeys();
  const open = async (change: Partial<OutboxEntry>) => JSON.parse(openReport(keys.privateKey, await sealWeb(keys.publicKey, await letterOf(entry(change), '0.3.20'))).toString('utf8'));
  assert.equal((await open({ kind: 'idea' })).kind, 'idea');
  assert.equal((await open({ kind: 'bug' })).kind, 'bug');
  assert.equal((await open({})).kind, undefined);
  assert.doesNotMatch((await open({ text: 'My key is password: hunter2' })).text, /hunter2/, 'the page\'s own redaction stands');
});
