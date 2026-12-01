// Upstream ORENDA #854 point 1 (Konrad 24.11.2026, upstream e5fcf0d6/ecc09f82): a company agent moved to an employee's PC
// ran there AND on the company PC. Upstream's cause is its 0.3.18 move ("Umzug") – company agents' rows travel to an
// employee's PC (fromEmployer) and that PC stores its own id as "here". Plus never took that architecture: agents rows do
// not go on an employee link (tables.ts: agents has no `employee` scope) and an employee's PC takes only chats, messages
// and tasks from its employer (rows.ts receive) – an agent homed on an employee's PC runs on the company PC, only its
// device tools go there (home.ts). These assertions pin that one-PC-at-a-time invariant for Plus (port 27.11.2026).
// Owns: these assertions only. Never: a real mesh or engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent } from '../chat/harness.ts';
import { AgentRepo } from '../../../src/runtime/store/agents.ts';
import { firesHere, homeElsewhere } from '../../../src/runtime/devices/sync/home.ts';
import type { Agent } from '../../../src/shared/model/org.ts';
import { link, makePc, Net, settle, type Pc } from './sync-net.ts';

const LENA = 'per_lena000001';
const MIRA = 'ag_mira';

/** The PC's org reads the agents table, as the real one does (a synced row changes what it says). */
function dbOrg(pc: Pc): void {
  const repo = new AgentRepo(pc.h.db);
  Object.assign(pc.h.org, {
    get: (id: string) => repo.get(id),
    require: (id: string) => { const found = repo.get(id); if (!found) throw new Error(`missing ${id}`); return found; },
    list: () => repo.list(),
    add: (one: Agent) => { repo.save(one); return one; },
  });
}

/** The company's PC dev_a with Mira (home `deviceId`, none: dev_a itself) and Lena's PC dev_e joined as her employee PC. */
async function company(deviceId?: string) {
  const net = new Net();
  const a = makePc(net, 'dev_a');
  const e = makePc(net, 'dev_e');
  dbOrg(a);
  dbOrg(e);
  a.h.db.run(`INSERT INTO people (id, name, status, created_at, updated_at) VALUES (?, 'Lena', 'active', 0, 0)`, [LENA]);
  a.h.org.add(agent(MIRA, 'Mira', { instructions: 'Private setup of the company.', createdAt: a.h.clock.now() - 20_000, ...(deviceId ? { deviceId } : {}) }));
  link(a, e, LENA);
  assert.ok(await a.sync.catchUp('dev_e', undefined));
  await settle();
  return { net, a, e };
}

const runsOn = (pc: Pc) => Boolean(pc.h.org.get(MIRA)) && !homeElsewhere(pc.h.services, MIRA);

for (const [label, deviceId] of [['homed on the employee\'s PC', 'dev_e'], ['at home on the company PC', undefined]] as const) {
  test(`a company agent ${label} runs on exactly one PC – the company's`, async () => {
    const { a, e } = await company(deviceId);
    assert.equal(e.h.db.get('SELECT 1 AS hit FROM agents WHERE id = ?', [MIRA]), undefined, 'its row (setup included) never reaches the employee\'s PC');
    assert.equal(runsOn(a), true, 'the company PC runs it (its device tools go to the employee\'s PC)');
    assert.equal(runsOn(e), false);
    assert.equal(firesHere(a.h.services, MIRA), true, 'its schedules fire on the company PC');
  });
}

test('an employee\'s PC refuses an agents row from its employer, so it never runs the company\'s agent too', async () => {
  const { a, e } = await company('dev_e');
  const row = a.h.db.get<Record<string, unknown>>('SELECT * FROM agents WHERE id = ?', [MIRA])!;
  await e.handlers.get('sync.rows')!({ items: [{ t: 'agents', id: MIRA, at: a.h.clock.now(), row: { ...row, device_id: 'dev_e' } }] }, 'dev_a');
  await settle();
  assert.equal(e.h.db.get('SELECT 1 AS hit FROM agents WHERE id = ?', [MIRA]), undefined, 'an older or upstream company PC sending it changes nothing');
  assert.equal(runsOn(e), false);

  // control: the same item from one of Lena's own PCs (a 'ceo' link there) is taken – the refusal above is the link's scope
  const own = makePc(new Net(), 'dev_c');
  link(own, e);
  await e.handlers.get('sync.rows')!({ items: [{ t: 'agents', id: MIRA, at: a.h.clock.now(), row: { ...row, device_id: 'dev_e' } }] }, 'dev_c');
  await settle();
  assert.ok(e.h.db.get('SELECT 1 AS hit FROM agents WHERE id = ?', [MIRA]), 'a well-formed row on a full link is stored');
});
