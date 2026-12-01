// Upstream 0.3.20 (24.11.2026, "no main PC"), Plus adaptation: the person's schedules fire on the CEO PC with the smallest
// id among those that are not gone (home.ts firesHere: out of reach here for TAKEOVER_MS). Upstream runs that clock in its
// takeover watch; Plus has none, so this one starts it with the sync (watchAwayFrom) and places the schedules again once one
// of my PCs has been out of reach for TAKEOVER_MS – a link that comes up places them at once (service.ts), so the smaller PC
// takes them back as soon as it is there.
// Owns: that watch and one timer per PC out of reach. Never: decides where a schedule fires (home.ts) or writes schedules
// (tables.ts placeSchedules – the `place` it is given).

import type { RuntimeServices } from '../../contracts.ts';
import { DevicesRepo } from '../repo.ts';
import { isCeoPc, links, TAKEOVER_MS, watchAwayFrom } from './home.ts';

export interface FallbackTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
const realTimers: FallbackTimers = {
  set: (fn, ms) => { const handle = setTimeout(fn, ms); (handle as { unref?: () => void }).unref?.(); return handle; },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
/** A little past the mark, so the PC counts as gone when the timer looks. */
const SLACK_MS = 1_000;

/** Starts the watch; returns its stop. */
export function watchPersonFallback(s: Pick<RuntimeServices, 'db' | 'bus' | 'clock'>, place: () => void, timers: FallbackTimers = realTimers): () => void {
  const since = s.clock.now();
  watchAwayFrom(s.db, since);
  const repo = new DevicesRepo(s.db);
  const pending = new Map<string, unknown>();
  const clear = (id: string) => { const handle = pending.get(id); if (handle !== undefined) { timers.clear(handle); pending.delete(id); } };
  const arm = (id: string) => {
    clear(id);
    const record = repo.get(id);
    if (!record || record.status === 'online' || !isCeoPc(s.db, id)) return;
    const away = s.clock.now() - Math.max(record.lastSeenAt ?? 0, since);
    pending.set(id, timers.set(() => {
      pending.delete(id);
      place();
      const now = repo.get(id);
      if (now && now.status !== 'online' && s.clock.now() - Math.max(now.lastSeenAt ?? 0, since) < TAKEOVER_MS) arm(id); // seen again meanwhile
    }, Math.max(0, TAKEOVER_MS - away) + SLACK_MS));
  };
  const off = s.bus.on('device.upserted', (device) => {
    if (device.kind !== 'pc' || device.self) return;
    if (device.status === 'online' || device.status === 'revoked') clear(device.id); // service.ts places them for both
    else if (!pending.has(device.id)) arm(device.id);
  });
  for (const { record, link } of links(s.db)) if (link.kind === 'ceo' && record.status !== 'online') arm(record.id); // out of reach since before the start
  return () => { off(); for (const handle of pending.values()) timers.clear(handle); pending.clear(); };
}
