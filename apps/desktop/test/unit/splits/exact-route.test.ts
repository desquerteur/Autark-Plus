import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkforceError } from '../../../src/shared/errors.ts';
import { tellTool } from '../../../src/runtime/tools/builtin/agents-split-tell.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { part, world } from './fixture.ts';

const exactRoute = { model: 'codex:gpt-6.3-astra', effort: 'high' } as const;
const pinned = { ...exactRoute, accountId: 'acct_test' };

function setup() {
  const w = world();
  const model = { id: exactRoute.model, provider: 'codex', model: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', available: true, efforts: ['low', 'high'] };
  Object.assign(w.services, { catalog: { list: () => [model], get: (id: string) => id === model.id ? model : undefined } });
  return w;
}

test('brief, fork and nested parts keep inherited constraints across retries and a new service', () => {
  const w = setup();
  const group = w.splits.create(w.ctx({ exactRoute }), {
    goal: 'Test', wait: true, parts: [part('A'), part('B', { context: 'fork', exactRoute: pinned })],
  });
  assert.deepEqual(group.splits.map(s => s.exactRoute), [exactRoute, pinned]);
  const [a, b] = group.splits;
  const split = w.lanes.turns[1].turn;
  assert.deepEqual(split.exactRoute, pinned);
  const added = w.splits.create(w.ctx({ split }), { goal: 'More', parts: [part('C', { exactRoute })] });
  assert.deepEqual(added.splits[2].exactRoute, pinned);
  w.lanes.end(a.id, 'failed', { retryable: true, error: 'Busy' });
  assert.equal(w.lanes.turns.length, 4);
  assert.deepEqual(w.lanes.turns[3].turn.exactRoute, exactRoute);
  w.deps.repo.saveSplit({ ...b, exactRoute: undefined });
  assert.deepEqual(w.restart().splits.turnFor(b.id)?.exactRoute, pinned);
});

test('one incompatible part refuses the entire group before any write', () => {
  const w = setup();
  for (const change of [
    { model: 'cheap' }, { model: 'same' }, { effort: 'low' as const },
    { exactRoute: { ...pinned, accountId: 'other' } }, { exactRoute: { ...pinned, model: 'another' } },
  ]) {
    assert.throws(() => w.splits.create(w.ctx({ exactRoute: pinned }), {
      goal: 'Test', parts: [part('Valid'), part('Conflict', change)],
    }), WorkforceError);
  }
  assert.throws(() => w.splits.create(w.ctx(), {
    goal: 'Test', parts: [part('Unsupported', { exactRoute: { ...exactRoute, effort: 'max' } })],
  }), WorkforceError);
  assert.equal(w.deps.repo.listGroups().length, 0);
});

test('split_tell cannot retune an exact part or switch its live lane', async () => {
  const w = setup();
  const group = w.splits.create(w.ctx(), { goal: 'Test', wait: true, parts: [part('A', { exactRoute })] });
  const id = group.splits[0].id;
  Object.assign(w.lanes, { continueNow: () => assert.fail('must not switch') });
  assert.throws(() => w.splits.tune(id, { model: 'strong' }), WorkforceError);
  const ctx = { services: w.services, agent: w.org.get(group.agentId) } as ToolContext;
  const out = await tellTool.run({ groupId: group.id, to: 1, effort: 'low' }, ctx);
  const { told } = out.structured as { told: { idx: number; error: string }[] };
  assert.equal(told[0].idx, 1);
  assert.match(told[0].error, /exactly/);
  assert.equal(w.splits.turnFor(id)?.effort, undefined);
  assert.deepEqual(w.splits.tune(id, { temperature: 0.5 })?.exactRoute, exactRoute);
});
