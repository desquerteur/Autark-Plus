// #127: project chat lead selection, actual delivery and explicit overrides.
// Owns: these assertions. Never: reads a real project or calls a decision model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { KvRepo } from '../../../src/runtime/store/kv.ts';
import { PROJECTS_NS, projectId } from '../../../src/runtime/projects/service.ts';
import { agent, harness } from '../chat/harness.ts';

function setup() {
  const h = harness();
  const shop = path.resolve('shop');
  const homes = new Map([['ag_a', shop], ['ag_b', shop], ['ag_c', path.resolve('blog')]]);
  Object.assign(h.services, { agentCore: { homes: { stored: (id: string) => homes.get(id) } } });
  h.org.add(agent('ag_manager', 'Manager', { mode: 'manager' }));
  for (const id of homes.keys()) h.org.add(agent(id, id, { managerId: 'ag_manager' }));
  const record = (leadId: string, hidden = false) => new KvRepo(h.db).set(PROJECTS_NS, projectId(shop),
    { folder: shop, leadId, hidden, added: true, addedAt: h.clock.now() }, h.clock.now());
  const group = (ids: string[], lead?: string) => h.chats.create({ agentIds: ['ag_manager', ...ids], createdBy: 'human', lead }).id;
  return { ...h, group, record, homes };
}

test('one project agent leads and receives the owner’s unaddressed message instead of the manager', () => {
  const h = setup();
  const id = h.group(['ag_a']);
  assert.equal(h.chats.lead(id), 'ag_a');
  h.chats.send({ conversationId: id, authorId: 'human', body: 'How is the shop doing?' });
  assert.deepEqual(h.wakeRows().map(row => row.agent_id), ['ag_a']);
});

test('project lead wins with two project members, but not over an explicit lead or across projects', () => {
  const h = setup();
  h.record('ag_b');
  assert.equal(h.chats.lead(h.group(['ag_a', 'ag_b'])), 'ag_b');
  assert.equal(h.chats.lead(h.group(['ag_a'])), 'ag_a');
  assert.equal(h.chats.lead(h.group(['ag_a', 'ag_b'], 'ag_manager')), 'ag_manager');
  assert.equal(h.chats.lead(h.group(['ag_a', 'ag_b', 'ag_c'])), 'ag_manager');
});

test('a remaining lead stays; only a vacancy picks a replacement from the project', () => {
  const h = setup();
  const id = h.group(['ag_a', 'ag_b'], 'ag_manager');
  h.record('ag_b');
  h.chats.setMembers(id, { remove: ['ag_b'] }, 'human');
  assert.equal(h.chats.lead(id), 'ag_manager');
  h.chats.setMembers(id, { add: ['ag_b'], lead: 'ag_b' }, 'human');
  h.chats.setMembers(id, { remove: ['ag_b'] }, 'human');
  assert.equal(h.chats.lead(id), 'ag_a');
});

test('ambiguous, hidden, missing and unreadable homes keep the previous manager rule', () => {
  const h = setup();
  assert.equal(h.chats.lead(h.group(['ag_a', 'ag_b'])), 'ag_manager');
  h.record('ag_a', true);
  assert.equal(h.chats.lead(h.group(['ag_a'])), 'ag_manager');
  h.homes.clear();
  assert.equal(h.chats.lead(h.group(['ag_c'])), 'ag_manager');
  Object.assign(h.services, { agentCore: { homes: { stored: () => { throw Error('unavailable'); } } } });
  assert.equal(h.chats.lead(h.group(['ag_a'])), 'ag_manager');
});
