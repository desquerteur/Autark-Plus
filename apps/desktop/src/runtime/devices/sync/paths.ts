// A file, folder or media tab that came from another of the CEO's PCs reads and writes there (B-076, mesh method
// 'files.path', the way computer.preview asks a linked PC): files.readPath / writePath / listPath and the media tab's
// files.uploadPath name that PC in `device`, and this PC asks it – when its link is down at once "<name> is offline",
// so the tab says so calmly and its next look tries again. The other PC answers with its own file-tab rules
// (rpc/handlers/files-path.ts PATH_OPS – a stamp conflict stays a conflict). A media file it stores ('store') comes back
// with its `files` row, which this PC takes like a synced row (rows.ts); the bytes follow when first shown (blobs.ts
// needBlob pulls them from there). One mesh frame holds at most 8 MiB (channel.ts) and a larger one closes the whole
// link, so a save that cannot fit stays here with a clear answer, and a read whose text would not fit answers 'large'.
// B-081: a missing path's `near` (its similar paths, found there) comes back as it is; 'root' answers that PC's <data>,
// workspace and map – system.root with `device`, the new-tab page's Files cell of that PC.
// Owns: this forwarding and the peer method. Never: answers a PC that is no 'ceo' link, passes a request on to a third
// PC, or logs a path or a file's content.

import { gateOtherPcs } from '../other-pcs.ts';
import { checkNetHost } from '../../files/net-hosts.ts';
import { fingerprintOf } from '../../security/policy.ts';
import { WAIT_MS } from '../../security/approvals.ts';
import { peerGates } from '../../security/tool-gate.ts';
import path from 'node:path';
import { HUMAN_ID, SYSTEM_ID } from '../../../shared/ids.ts';
import { SECURITY_LABELS, type SecuritySwitch } from '../../../shared/model/security-settings.ts';
import { WorkforceError } from '../../../shared/errors.ts';
import type { FileRef, RootInfo } from '../../../shared/model/system.ts';
import '../../contracts/open-fs.ts'; // rootMaps on RuntimeServices (module augmentation)
import type { RuntimeServices } from '../../contracts.ts';
import { ROOT_README } from '../../root/layout.ts';
import { DevicesRepo } from '../repo.ts';
import { linkOf } from './home.ts';
import type { RowSync } from './rows.ts';

export type PathCaller = { person: true } | { agentId: string; agentName?: string } | Record<string, never>;
export type PathOp = 'read' | 'write' | 'list' | 'store' | 'root';
type Obj = Record<string, unknown>;
/** This PC's own operations on checked parameters (files-path.ts PATH_OPS). */
export type PathOps = Record<'read' | 'write' | 'list', (o: Obj) => Promise<unknown>>;

const plain = (value: unknown): value is Obj => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** What a request or an answer between PCs may hold, under the mesh's 8 MiB frame (channel.ts) with room for the rest. */
const FRAME_ROOM = 7 * 1024 * 1024;
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

export class RemotePaths {
  private readonly s: RuntimeServices;
  private readonly rows: RowSync;
  private readonly ops: PathOps;

  constructor(s: RuntimeServices, rows: RowSync, ops: PathOps) {
    this.s = s;
    this.rows = rows;
    this.ops = ops;
    hubs.set(s, this);
  }

  /** Runs `op` on linked CEO PC `device` (parameters without `device`); a media file stored there arrives with its row. */
  async forward(device: string, op: PathOp, params: Obj, by: PathCaller = {}): Promise<unknown> {
    const record = new DevicesRepo(this.s.db).get(device);
    if (!record || linkOf(record)?.kind !== 'ceo') throw new WorkforceError('not_found', 'That PC is not linked here.', { details: { deviceId: device } });
    if (!this.s.devices.online(device)) throw new WorkforceError('unavailable', `${record.name} is offline.`, { details: { deviceId: device, reachable: false } });
    if (op === 'write' && bytesOf(params) > FRAME_ROOM) throw new WorkforceError('bad_request', `This text is too large to save on ${record.name} (about 7 MB at most between PCs).`, { details: { deviceId: device } });
    const gates = peerGates(record.caps?.version);
    const answer = await this.s.devices.call(device, 'files.path', { ...params, op, ...(gates ? { by } : {}) }, undefined, gates && !('person' in by) ? WAIT_MS + 30_000 : undefined);
    if (op !== 'store') return answer;
    const { ref, item } = (plain(answer) ? answer : {}) as { ref?: FileRef; item?: unknown };
    if (!ref) throw new WorkforceError('unavailable', `${record.name} did not send the file.`);
    if (item) await this.rows.receive({ items: [item] }, device).catch((error: unknown) => this.s.log.info('stored file row not taken', { id: ref.id, error: String((error as Error)?.message ?? error) }));
    return ref;
  }

  /** 'files.path' from a CEO PC: the operation here. */
  async serve(params: unknown, from: string): Promise<unknown> {
    if (linkOf(new DevicesRepo(this.s.db).get(from))?.kind !== 'ceo') throw new WorkforceError('forbidden', 'Files are read only for the CEO\'s own PCs.');
    const { op, by, ...rest } = plain(params) ? params : {};
    if (!(plain(by) && by.person === true)) checkNetHost(this.s.db, rest.path); // The person's asking PC already checked consent.
    await this.gate(op, rest, by, from);
    if (op === 'read') {
      const answer = await this.ops.read(rest);
      if (!plain(answer) || bytesOf(answer) <= FRAME_ROOM) return answer;
      const { text: _text, ...facts } = answer;
      return { ...facts, state: 'large' };
    }
    if (op === 'write' || op === 'list') return this.ops[op](rest);
    if (op === 'root') return this.root();
    if (op !== 'store') throw new WorkforceError('bad_request', 'Unknown file request.');
    if (Object.keys(rest).some((key) => key !== 'path') || typeof rest.path !== 'string' || !path.isAbsolute(rest.path)) throw new WorkforceError('bad_request', 'A stored file needs its absolute path.');
    const ref = await this.s.files.putPath(rest.path);
    return { ref, item: this.rows.fileItem(ref.id) };
  }

  /** 'root': this PC's <data>, its workspace and its map (written when missing), as system.root says them here. */
  private async gate(op: unknown, rest: Obj, by: unknown, from: string): Promise<void> {
    const security = this.s.security;
    const target = typeof rest.path === 'string' ? rest.path : undefined;
    const caller = (plain(by) ? by : {}) as { person?: unknown; agentId?: unknown; agentName?: unknown };
    if (caller.person === true) return;
    const capability: SecuritySwitch = op === 'write' ? 'write' : 'read';
    const fingerprint = fingerprintOf(`files.path.${String(op)}`, { path: target ?? null });
    const pc = new DevicesRepo(this.s.db).get(from)?.name ?? 'a linked PC';
    const agentId = typeof caller.agentId === 'string' && caller.agentId ? caller.agentId : undefined;
    const named = typeof caller.agentName === 'string' ? caller.agentName.slice(0, 60) : undefined;
    await gateOtherPcs(this.s, { // Umzug H1: what calls from agents on other PCs get here
      agentId, agentName: named ? `${named} (${pc})` : undefined, fingerprint: `${fingerprint}:otherPcs`,
      summary: op === 'root' ? 'Look at its folders' : `${capability === 'write' ? 'Change' : 'Read'} ${target ?? 'a file'}`,
    }, pc);
    if (!security || op === 'root' || !target) return; // a request without a path is refused by its operation
    if (agentId && agentId !== HUMAN_ID && agentId !== SYSTEM_ID) {
      let known: string | undefined;
      try { known = this.s.org.get(agentId)?.name; } catch { known = undefined; }
      const result = await security.gate({
        agentId, capability, path: target, fingerprint, summary: `${capability === 'write' ? 'Change' : 'Read'} ${target} (from ${pc})`,
        ...(known ? {} : { agentName: named ? `${named} (${pc})` : `Agent from ${pc}` }),
      });
      if (!result.ok) throw new WorkforceError('forbidden', result.text);
      return;
    }
    if (security.check({ agentId: '', capability, path: target, fingerprint }) === 'open') return;
    throw new WorkforceError('forbidden', `${SECURITY_LABELS[capability]} is closed on ${this.selfName()} for this file, and the call from ${pc} names no agent (a script, or a PC on an older Autark – updating it helps): there is nobody the app could ask. The person opens the file in Autark.`);
  }

  private selfName(): string {
    try { return this.s.devices.self().name; } catch { return 'this PC'; }
  }

  private root(): RootInfo {
    this.s.rootMaps?.writeRoot();
    const { data, workspace } = this.s.paths;
    return { path: data, workspace, readme: path.join(data, ROOT_README) };
  }
}

const hubs = new WeakMap<object, RemotePaths>();

/** This runtime's forwarding (made by the sync, devices/sync/service.ts). */
export function remotePathsOf(s: object): RemotePaths {
  const hub = hubs.get(s);
  if (!hub) throw new WorkforceError('unavailable', 'Linked PCs are not available in this runtime.');
  return hub;
}
