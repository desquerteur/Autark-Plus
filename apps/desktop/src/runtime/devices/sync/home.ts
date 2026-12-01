// What a link between two PCs carries (owner 31.10. and 04.11.2026: the CEO's PCs share everything, an
// employee's PC sees its person's chats and tasks) and where an agent runs: on its home PC ("jeder hat halt was
// zu Hause"). An agent without a home (device_id NULL) lives on the PC that made it; a row leaving that PC carries
// its id (tables.ts), so the other PCs never run it too.
// Link kinds: 'ceo' – one of the CEO's own PCs (full sync both ways, turns follow the home); 'employee' – the other
// PC joined this one as an employee (it gets that person's chats and tasks; only the person's own lines and task
// changes come back, employee.ts); 'employer' – this PC joined the other one as an employee (it receives those and
// sends back only its person's own part). An agent homed on a PC linked here that
// is no 'ceo' link (an employee's PC, a removed PC) keeps its turns here, only its device tools go there; one homed
// on a PC this PC never linked runs on the CEO PC that knows it. A schedule fires on one PC only (firesHere).
// Owns: these reads. Never: writes, dials or decides wakes (the dispatcher's gate, rows.ts hands them over).

import type { RuntimeServices } from '../../contracts.ts';
import { DevicesRepo, type DeviceRecord } from '../repo.ts';

export type Link = { kind: 'ceo' } | { kind: 'employee'; personId: string } | { kind: 'employer' };

/** What the link to `record` carries; undefined for this PC, a phone, a removed or half-paired PC. */
export function linkOf(record: DeviceRecord | undefined): Link | undefined {
  if (!record || record.kind !== 'pc' || record.self || record.revokedAt || record.status === 'revoked' || record.status === 'pairing') return undefined;
  if (record.personId) return { kind: 'employee', personId: record.personId };
  return record.joinedAs === 'employee' ? { kind: 'employer' } : { kind: 'ceo' };
}

/** Every linked PC with what its link carries. */
export function links(db: RuntimeServices['db']): Array<{ record: DeviceRecord; link: Link }> {
  const out: Array<{ record: DeviceRecord; link: Link }> = [];
  for (const record of new DevicesRepo(db).list({ kinds: ['pc'] })) {
    const link = linkOf(record);
    if (link) out.push({ record, link });
  }
  return out;
}

/** This PC's device id (the devices row marked self). */
export function selfId(db: RuntimeServices['db']): string {
  return new DevicesRepo(db).self()?.id ?? '';
}

/**
 * The home of an agent whose turns do not run here, else undefined. They run here without a home, with this PC as
 * home, or with a home linked here that is no 'ceo' link (an employee's PC, a removed PC). A home this PC never
 * linked is another CEO PC's link (its turns run there) – unless this PC has no CEO link at all.
 */
export function homeElsewhere(services: Pick<RuntimeServices, 'db' | 'org'>, agentId: string): string | undefined {
  let home: string | undefined;
  try { home = services.org.get(agentId)?.deviceId; } catch { return undefined; }
  if (!home) return undefined;
  const record = new DevicesRepo(services.db).get(home);
  if (record) return linkOf(record)?.kind === 'ceo' ? home : undefined;
  return links(services.db).some(({ link }) => link.kind === 'ceo') ? home : undefined;
}

/**
 * Whether a wake from another PC (its `origin.source`) says that PC compared the agent's SYSTEM.md standard ('standard') or
 * a prompt ('system-prompt:…') with its own release: the agent's home PC keeps both itself and wakes nobody for them
 * (org/standard.ts, context/prompt-updates.ts), so it is never news there. 25.11.2026 (ORENDA 16:31–16:42): a 0.3.9 PC
 * re-sent "New standard SYSTEM.md" at every link-up; the old guard covered prompts only, never 'standard'.
 */
export const ownWake = (source: string | undefined): boolean => source === 'standard' || (source?.startsWith('system-prompt') ?? false);

/** How long one of my PCs is out of reach here before the person's schedules fire on the next one (upstream 0.3.20). */
export const TAKEOVER_MS = 120_000;
/** Since when this runtime watches its links (sync/person-fallback.ts, at sync start), by database. */
const watching = new WeakMap<object, number>();

/** The watch starts at `at`: a PC out of reach since before counts from then (a start before the links are up takes nothing over). */
export function watchAwayFrom(db: RuntimeServices['db'], at: number): void {
  watching.set(db, at);
}

/**
 * 24.11.2026 (upstream 0.3.20, no main PC): whether `record` – one of my PCs linked here – is out of the person's schedules:
 * out of reach for TAKEOVER_MS (from the later of its last-seen time and the start of the watch). Without that watch or
 * without the online view, every PC counts, as before.
 */
function gone(services: Partial<Pick<RuntimeServices, 'db' | 'clock' | 'devices'>>, record: DeviceRecord): boolean {
  const since = services.db ? watching.get(services.db) : undefined;
  if (since === undefined || !services.clock || !services.devices) return false;
  try { if (services.devices.online(record.id)) return false; } catch { return false; }
  return services.clock.now() - Math.max(record.lastSeenAt ?? 0, since) >= TAKEOVER_MS;
}

/**
 * Whether this PC fires a schedule: an agent's where the agent runs, the person's on the CEO PC with the smallest id among
 * those that are not gone (24.11.2026, upstream 0.3.20: a fallback while the smaller PC is out, no fixed main PC; a PC coming
 * back does not post an occurrence twice – the scheduler finds the post's meta.plannedAt in the synced chat).
 */
export function firesHere(services: Pick<RuntimeServices, 'db' | 'org'> & Partial<Pick<RuntimeServices, 'clock' | 'devices'>>, ownerId: string): boolean {
  let agent = false;
  try { agent = Boolean(services.org.get(ownerId)); } catch { agent = false; }
  if (agent) return !homeElsewhere(services, ownerId);
  const self = selfId(services.db);
  return links(services.db).every(({ record, link }) => link.kind !== 'ceo' || record.id > self || gone(services, record));
}

/** Whether this authenticated link is one of the person's own PCs. */
export function isCeoPc(db: RuntimeServices['db'], id: string): boolean { return linkOf(new DevicesRepo(db).get(id))?.kind === 'ceo'; }
