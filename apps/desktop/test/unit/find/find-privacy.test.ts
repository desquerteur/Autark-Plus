// Private memory must not affect public search metadata, ranking or result limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Db } from '../../../src/runtime/db/database.ts';
import { migrate } from '../../../src/runtime/db/migrate.ts';
import { KnowledgeStore, type MemoryVectors } from '../../../src/runtime/knowledge/service.ts';
import { ManualClock } from '../../../src/runtime/system/clock.ts';
import { FindService } from '../../../src/runtime/find/service.ts';
import { findTools } from '../../../src/runtime/tools/builtin/find.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { Agent } from '../../../src/shared/model/org.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import type { KnowledgeItem } from '../../../src/shared/model/knowledge.ts';

const agent = (id: string) => ({ id, skills: [] }) as unknown as Agent;
const caller = { agent: agent('ag_a'), via: 'agent' as const };

function world(t: { after(fn: () => void): void }, semantic = false) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'plus-find-privacy-'));
  const db = new Db(':memory:');
  migrate(db);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const clock = new ManualClock();
  const searches: string[][] = [];
  const vectors = {
    available: () => semantic,
    onFileChanged() {}, onFileRemoved() {},
    async embed() { return { embedded: 0, reembedded: 0, unchanged: 0, skipped: [] }; },
    async search(input) {
      searches.push(input.in);
      const paths = await knowledge.search({ text: '', folders: [''], limit: 255 });
      const allowed = paths.map(({ item }) => `memory/${item.id.replaceAll(':', '/')}`)
        .filter((file) => input.in.some((place) => file === place || file.startsWith(`${place}/`)));
      return { hits: allowed.map((file) => ({ path: file, chunk: 0, score: 0.9, snippet: 'SENTINEL snippet' })).slice(0, input.k), searched: { places: input.in, embeddedFiles: allowed.length } };
    },
  } as MemoryVectors;
  const knowledge = new KnowledgeStore({ db, clock, root: path.join(root, 'memory'), vectors: () => vectors });
  const services = { knowledge, db, clock, settings: { get: () => ({ profile: { timezone: 'UTC' } }) } } as unknown as RuntimeServices;
  const find = new FindService(() => services);
  function write(folder: string, title: string) {
    return knowledge.memoryWrite({ folder, title, description: `${title} description`, text: `quasar ${title} body` }).path.replaceAll('/', ':');
  }
  return { knowledge, services, find, searches, write };
}

test('private corrections cannot reveal their destination or record use', async () => {
  let corrections = 0;
  let uses = 0;
  const items = new Map<string, KnowledgeItem>([
    ['private-old', { id: 'private-old', scope: 'agent', scopeId: 'ag_b', expiredAt: 1 } as KnowledgeItem],
    ['public-old', { id: 'public-old', scope: 'global', expiredAt: 1 } as KnowledgeItem],
    ['private-new', { id: 'private-new', scope: 'agent', scopeId: 'ag_b' } as KnowledgeItem],
  ]);
  const services = {
    knowledge: { get: (id: string) => items.get(id), markUsed: () => { uses++; } },
    db: { get: () => { corrections++; return { id: 'private-new' }; } },
  } as unknown as RuntimeServices;
  const find = new FindService(() => services);
  await assert.rejects(find.open(caller, { id: 'note:private-old' }), /does not exist/);
  assert.equal(corrections, 0, 'a hidden starting note is refused before following its correction');
  await assert.rejects(find.open(caller, { id: 'note:public-old' }), /does not exist/);
  assert.equal(corrections, 1, 'the current correction is independently checked');
  assert.equal(uses, 0, 'no usage side effect for denied opens');
});

for (const semantic of [false, true]) {
  test(`find privacy (${semantic ? 'semantic' : 'words'}): hidden notes cannot fill limits, expose metadata or change public ranking`, async (t) => {
    const w = world(t, semantic);
    const publicIds = ['company', 'branches/sp_other', 'chats/ch_other', 'free'].map((folder) => w.write(folder, `shared ${folder.replaceAll('/', ' ')}`));
    const before = await w.find.find(caller, { query: 'quasar', kinds: ['note'], limit: 4 });
    for (let i = 0; i < 15; i++) w.write('agents/ag_b', `SENTINEL quasar ${i}`);
    const thoughts = w.write('agents/ag_b', 'thoughts');
    const after = await w.find.find(caller, { query: 'quasar', kinds: ['note'], limit: 4 });
    assert.deepEqual(after, before, 'private documents do not participate in the search corpus');
    assert.deepEqual(new Set(after.map((hit) => hit.id)), new Set(publicIds.map((id) => `note:${id}`)));
    assert.doesNotMatch(JSON.stringify(after), /SENTINEL|ag_b|thoughts/);
    const listed = await w.knowledge.search({ text: '', folders: [''], readerAgentId: caller.agent.id, limit: 255 });
    assert.equal(listed.length, 4, 'private metadata is absent from empty-query result counts too');
    assert.equal((await w.find.find(caller, { query: 'SENTINEL', folders: ['agents/ag_b'], kinds: ['note'] })).length, 0);
    const ctx = { agent: caller.agent, services: w.services, signal: new AbortController().signal } as unknown as ToolContext;
    const output = await findTools.find((tool) => tool.name === 'knowledge.find')!.run({ query: 'quasar', kinds: ['note'] }, ctx);
    assert.doesNotMatch(JSON.stringify(output), /SENTINEL|ag_b|thoughts/);
    await assert.rejects(w.find.open(caller, { id: `note:${thoughts}` }), /does not exist/);
    assert.match((await w.find.open({ agent: agent('ag_b'), via: 'agent' }, { id: `note:${thoughts}` })).text, /thoughts/);
    assert.match((await w.find.open({ via: 'owner' }, { id: `note:${thoughts}` })).text, /thoughts/);
    const own = await w.find.find({ agent: agent('ag_b'), via: 'agent' }, { query: 'quasar', folders: ['agents/ag_b'], kinds: ['note'] });
    assert.ok(own.length > 0);
    // Wording is not authority: an agent cannot impersonate the person via this label.
    assert.equal((await w.find.find({ ...caller, via: 'owner' }, { query: 'SENTINEL', folders: ['agents/ag_b'], kinds: ['note'] })).length, 0);
    if (semantic) assert.ok(w.searches.every((places) => !places.includes('memory')), 'semantic ranking receives only allowed files');
  });
}
