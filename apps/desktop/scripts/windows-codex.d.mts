// The gate accepts untrusted operator observations; it checks their shape and the journal at runtime.
import type { DatabaseSync } from 'node:sqlite';

export function checkArchive(names: string[], read: (name: string) => string): void;
export function checkLaunches(db: DatabaseSync, hash: string, evidence: { shortcut?: unknown; updater?: unknown }): void;
