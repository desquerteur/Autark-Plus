// #121: the paired phone's text outbox. No expiration and no local copy of recognized credentials.
// Owns: ordered IndexedDB writes and reads. Never: sends, or treats a failed delete as success.
import type { ParamsOf } from '../../shared/api/methods.ts';
import { findKeys } from '../../shared/secrets/token-patterns.ts';
import type { KeyValue } from '../lib/take-store.ts';
import { idbDelete, idbGet, idbSet, idbSweep } from '../pwa/idb.ts';

export interface StoredLine {
  clientId: string;
  deviceId: string;
  createdAt: number;
  order: number;
  params: ParamsOf<'messages.send'>;
  refused?: boolean;
}

const prefix = 'chat-out:';
const storage: KeyValue = {
  get: idbGet, set: idbSet, remove: idbDelete,
  values: async key => {
    const rows: unknown[] = [];
    await idbSweep(key, value => { rows.push(value); return false; });
    return rows;
  },
};

let kv: KeyValue | null = typeof indexedDB === 'undefined' ? null : storage;
export function useOutboxStorage(next: KeyValue | null): void { kv = next; }

export function sensitive(body: string): boolean {
  return findKeys(body, { apps: false }).length > 0
    || /\b(?:password|passwd|pwd|passwort|kennwort|secret|token|api[_-]?key|authorization|client[_-]?secret)\s*[:=]\s*\S/i.test(body)
    || /[?&#](?:key|sig|signature|code|access_token|refresh_token|auth)=[^&\s#]+/i.test(body);
}

function valid(value: unknown): value is StoredLine {
  const row = value as Partial<StoredLine> | null;
  const p = row?.params;
  return !!row && typeof row.clientId === 'string' && typeof row.deviceId === 'string'
    && Number.isSafeInteger(row.createdAt) && Number.isFinite(new Date(row.createdAt!).getTime()) && Number.isSafeInteger(row.order)
    && !!p && p.clientId === row.clientId && typeof p.conversationId === 'string' && typeof p.body === 'string'
    && !p.attachments?.length && !p.secrets?.length && !p.speech && !p.marks && !sensitive(p.body);
}

export async function savedLines(): Promise<StoredLine[]> {
  if (!kv) return [];
  return (await kv.values(prefix)).filter(valid).sort((a, b) => a.order - b.order);
}

export async function saveLine(line: StoredLine): Promise<boolean> {
  if (!kv || !valid(line)) return false;
  const { clientId, deviceId, createdAt, order, params, refused } = line;
  try {
    await kv.set(prefix + clientId, { clientId, deviceId, createdAt, order, params, refused });
    return true;
  } catch { return false; }
}

export async function deleteLine(clientId: string): Promise<void> {
  if (!kv) throw new Error('Phone storage is unavailable.');
  await kv.remove(prefix + clientId);
}
