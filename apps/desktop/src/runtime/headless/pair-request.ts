// AF-025 with upstream 0.3.18's person-only pairing (security/rpc-map.ts PERSON_ONLY pwa.link): `pair` no longer asks
// the runtime for a link over RPC – an owner token from runtime.json is what any agent's shell can read, and a pairing
// link mints a person session. Instead `pair` drops <data>/pair-request; the headless runtime notices it, removes it and
// prints a fresh pairing link and code to its OWN console (the terminal it runs in, or the service journal). Whoever
// wrote the file never gets the code back, so the request is harmless in anyone's hands: only the person who reads the
// runtime's console can pair.
// Owns: the request file, its watcher and the wait for it to be taken. Never: makes or prints a link itself.

import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const PAIR_REQUEST_FILE = 'pair-request';

export interface PairRequestFs {
  exists(file: string): boolean;
  write(file: string, text: string): void;
  remove(file: string): void;
}

const realFs: PairRequestFs = {
  exists: (file) => existsSync(file),
  write: (file, text) => writeFileSync(file, text, { mode: 0o600 }),
  remove: (file) => unlinkSync(file),
};

/** Writes the request and waits until the runtime took it; false when nobody took it within `timeoutMs`. */
export async function requestPair(dataDir: string, options: { timeoutMs?: number; pollMs?: number; fs?: PairRequestFs; now?: () => number } = {}): Promise<boolean> {
  const fs = options.fs ?? realFs;
  const now = options.now ?? Date.now;
  const file = path.join(dataDir, PAIR_REQUEST_FILE);
  fs.write(file, `${new Date(now()).toISOString()}\n`);
  const until = now() + (options.timeoutMs ?? 15_000);
  while (now() < until) {
    if (!fs.exists(file)) return true;
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 200));
  }
  try { fs.remove(file); } catch { /* taken in the last moment, or gone */ }
  return false;
}

/** Checks for a request every `intervalMs`; a request found is removed first, then `onRequest` runs. Returns stop(). */
export function watchPairRequests(dataDir: string, onRequest: () => Promise<void> | void, options: { intervalMs?: number; fs?: PairRequestFs } = {}): () => void {
  const fs = options.fs ?? realFs;
  const file = path.join(dataDir, PAIR_REQUEST_FILE);
  let busy = false;
  const tick = async () => {
    if (busy || !fs.exists(file)) return;
    busy = true;
    try {
      try { fs.remove(file); } catch { return; }
      await onRequest();
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, options.intervalMs ?? 1_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
