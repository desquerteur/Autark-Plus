// #121: one text FIFO per chat on its original PC. Store before sending. Never silently approve stale lines.
// Owns: admission, retry, age decisions and per-chat ordering. Never: sends attachments or switches PCs.
import { computed, effect, signal } from '@preact/signals';
import type { ParamsOf } from '../../shared/api/methods.ts';
import { connectionFailure, rpc } from '../lib/rpc.ts';
import { session } from '../lib/session.ts';
import { messagesFor, systemInfo } from '../lib/store.ts';
import { toastError } from '../lib/toasts.ts';
import { discardQueuedDraft } from './composer/draft.ts';
import { noteSavedKeys } from './message-keys.ts';
import { addPending, confirmedSend, pendingSends, removePending, resolvePending, updatePending } from './pending-sends.ts';
import { deleteLine, savedLines, saveLine, type StoredLine } from './outbox-store.ts';

export const REVIEW_AFTER_MS = 3 * 60 * 60 * 1000;
interface Line extends StoredLine {
  memoryOnly?: boolean;
  busy?: boolean;
  approved?: boolean;
  asked?: boolean;
  review?: boolean;
}
export const held = signal<readonly Line[]>([]);
export const reviewOpen = signal(false);
export const reviewLines = computed(() => held.value.filter(l => l.review && !l.busy
  && l.deviceId === systemInfo.value?.deviceId && session.value?.kind === 'device'));
const workers = new Map<string, Promise<void>>();
const dirty = new Set<string>();
let order = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const key = (l: Line) => l.deviceId + ':' + l.params.conversationId;
const current = (id: string) => held.peek().find(l => l.clientId === id);
const refresh = () => { held.value = [...held.peek()]; };

function show(l: Line): void {
  if (pendingSends.peek().some(p => p.clientId === l.clientId)) return;
  discardQueuedDraft(l.params.conversationId, l.params.body);
  addPending({ clientId: l.clientId, conversationId: l.params.conversationId, body: l.params.body,
    createdAt: l.createdAt, attachments: [], state: l.refused ? 'failed' : 'sending', deviceId: l.deviceId });
}

// Serialize storage admission only: a slow chat must not block other chats.
let storage = Promise.resolve();
function serial(fn: () => Promise<void>): Promise<void> {
  const run = storage.then(fn);
  storage = run.catch(() => undefined);
  return run;
}

export function restoreHeld(): Promise<void> {
  return serial(async () => {
    const rows = await savedLines();
    const lines = [...held.peek()];
    for (const row of rows) {
      order = Math.max(row.order, order);
      if (!current(row.clientId)) lines.push(row);
    }
    held.value = lines.sort((a, b) => a.order - b.order);
    for (const l of lines) if (session.peek()?.kind === 'device' && l.deviceId === systemInfo.peek()?.deviceId) show(l);
  });
}

function updateReview(): void {
  clearTimeout(timer);
  const now = Date.now();
  let next = Infinity;
  let ask = false;
  for (const l of held.peek()) {
    if (l.deviceId !== systemInfo.peek()?.deviceId || l.busy || l.approved || l.refused) continue;
    const left = l.createdAt + REVIEW_AFTER_MS - now;
    if (left >= 0 && !l.review) { next = Math.min(next, left + 1); continue; }
    l.review = true;
    if (!l.asked && rpc.status.peek() === 'open') { l.asked = true; ask = true; }
  }
  refresh();
  if (!reviewLines.peek().length) reviewOpen.value = false;
  else if (ask) reviewOpen.value = true;
  if (Number.isFinite(next) && typeof window !== 'undefined') timer = setTimeout(updateReview, Math.min(next, REVIEW_AFTER_MS));
}

async function forget(l: Line): Promise<boolean> {
  try {
    if (!l.memoryOnly) await deleteLine(l.clientId);
    held.value = held.peek().filter(other => other !== l);
    removePending(l.clientId);
    return true;
  } catch (error) {
    toastError(error, 'Could not remove the waiting message');
    return false;
  }
}

async function drain(chat: string): Promise<void> {
  while (rpc.status.peek() === 'open' && session.peek()?.kind === 'device') {
    const l = held.peek().find(item => key(item) === chat);
    if (!l || l.refused || l.busy || l.deviceId !== systemInfo.peek()?.deviceId) return;
    const { conversationId, body } = l.params;
    const confirmed = () => confirmedSend(messagesFor(conversationId).peek(), l.clientId, conversationId);
    try {
      const pc = await rpc.call('system.info');
      if (pc.deviceId !== l.deviceId || session.peek()?.kind !== 'device' || rpc.status.peek() !== 'open'
        || current(l.clientId) !== l || l.busy) return;
      let sent = confirmed();
      const elapsed = Math.max(0, Date.now() - l.createdAt);
      if (!sent && !l.approved && (l.review || elapsed > REVIEW_AFTER_MS)) return;
      l.busy = true;
      refresh();
      if (!sent) {
        // Commit manual-only recovery BEFORE sending. A refusal must survive even if every
        // subsequent storage write fails or the page closes before we see the response.
        if (!l.memoryOnly && !await saveLine({ ...l, refused: true })) {
          throw new Error('Could not save send status. Check device storage and try again.');
        }
        const waitedMs = Math.max(0, Date.now() - l.createdAt);
        if (rpc.status.peek() !== 'open' || session.peek()?.kind !== 'device'
          || systemInfo.peek()?.deviceId !== l.deviceId || current(l.clientId) !== l
          || (!l.approved && waitedMs > REVIEW_AFTER_MS)) return;
        l.approved = false;
        sent = await rpc.call('messages.send', {
          ...l.params, targetPc: l.deviceId, ...(waitedMs >= 1000 ? { waitedMs } : {}),
        });
      }
      if (!await forget(l)) return;
      resolvePending(l.clientId, sent);
      noteSavedKeys(body, sent.body);
    } catch (error) {
      const sent = confirmed();
      if (sent) {
        if (!await forget(l)) return;
        resolvePending(l.clientId, sent);
        continue;
      }
      if (!l.busy) return;
      // Only a transport failure can re-enable automatic delivery with the same client id.
      if (connectionFailure(error) && (l.memoryOnly || await saveLine(l))) return;
      l.refused = true;
      updatePending(l.clientId, { state: 'failed', error: error instanceof Error ? error.message : 'Not confirmed' });
      return;
    } finally {
      l.busy = false;
      updateReview();
    }
  }
}

function run(chat: string): Promise<void> {
  const running = workers.get(chat);
  if (running) { dirty.add(chat); return running; }
  const task = (async () => {
    do { dirty.delete(chat); await drain(chat); } while (dirty.has(chat));
  })().finally(() => { workers.delete(chat); if (dirty.delete(chat)) void run(chat); });
  workers.set(chat, task);
  return task;
}

export async function flushHeld(): Promise<void> {
  await storage;
  if (session.peek()?.kind !== 'device') return;
  const lines = held.peek().filter(l => l.deviceId === systemInfo.peek()?.deviceId);
  for (const l of lines) show(l);
  updateReview();
  await Promise.all([...new Set(lines.map(key))].map(run));
}

export async function queueText(params: ParamsOf<'messages.send'>, deviceId: string, staged: () => void): Promise<boolean> {
  const clientId = params.clientId!;
  const createdAt = Date.now();
  await serial(async () => {
    const l: Line = { params, clientId, deviceId, createdAt, order: ++order };
    l.memoryOnly = !await saveLine(l);
    held.value = [...held.peek(), l];
    staged();
  });
  const l = current(clientId);
  if (l) await run(key(l));
  updateReview();
  return !current(clientId);
}

export async function decideHeld(ids: readonly string[], action: 'send' | 'delete'): Promise<void> {
  const selected = new Set(ids);
  const blocked = new Set<string>();
  const changed = new Set<string>();
  for (const l of held.peek()) {
    if (l.deviceId !== systemInfo.peek()?.deviceId || session.peek()?.kind !== 'device') continue;
    const chat = key(l);
    if (!selected.has(l.clientId) || l.busy) { blocked.add(chat); continue; }
    if (action === 'delete') {
      l.busy = true;
      refresh();
      if (!await forget(l)) { l.busy = false; blocked.add(chat); }
    } else {
      if (blocked.has(chat)) continue;
      l.approved = true;
      l.review = false;
      l.refused = false;
      updatePending(l.clientId, { state: 'sending', error: undefined });
    }
    changed.add(chat);
  }
  updateReview();
  await Promise.all([...changed].map(run));
}

export async function retryHeld(id: string): Promise<boolean> {
  await decideHeld([id], 'send');
  return !current(id);
}

rpc.onOpen(() => { void flushHeld(); });
if (typeof indexedDB !== 'undefined') {
  void restoreHeld().then(flushHeld, error => toastError(error, 'Could not read waiting messages'));
  effect(() => {
    const pc = systemInfo.value;
    if (session.value?.kind === 'device' && pc) queueMicrotask(() => { void flushHeld(); });
  });
}
