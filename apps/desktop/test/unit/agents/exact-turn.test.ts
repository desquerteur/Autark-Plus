// Owns: turn-level negative controls for exact dispatch. Never: invokes providers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnExecutor } from '../../../src/runtime/agents/turn.ts';
import { Journal } from '../../../src/runtime/runs/journal.ts';
import { setup } from './fixture.ts';
import type { ModelInfo } from '../../../src/shared/model/providers.ts';

function restricted() {
  const h = setup();
  const exactRoute = { model: h.route.modelId, effort: h.route.effort };
  h.org.add({ ...h.tom, modelPolicy: { exactRoute } });
  h.services.runs = new Journal({ db: h.db, bus: h.bus, clock: h.clock });
  const info = { id: exactRoute.model, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
    name: 'Opus', caps: {}, available: true, accounts: [h.account.id], efforts: ['medium', 'high'] } as ModelInfo;
  Object.assign(h.services.catalog, { get: () => info, list: () => [info] });
  const calls: string[] = [];
  const tools: string[] = [];
  h.services.tools.call = async name => { tools.push(name); return { content: [] }; };
  h.state.script = async input => { calls.push(input.model); return { text: 'Ready', stop: 'done' }; };
  h.services.router = { route: async () => ({ ...h.route }) } as typeof h.services.router;
  h.chats.send({ conversationId: h.chat.id, authorId: 'human', body: 'Test' });
  return { ...h, calls, tools, exactRoute, run: () => new TurnExecutor(() => h.services).execute(h.request()) };
}

test('an exact Astra/high request reaches the engine with its required effort', async () => {
  const h = restricted();
  const exactRoute = { model: 'codex:gpt-6.3-astra', effort: 'high' as const };
  h.org.add({ ...h.tom, modelPolicy: { exactRoute } });
  Object.assign(h.engine, { id: 'codex' });
  Object.assign(h.account, { provider: 'codex', plan: 'prolite' });
  Object.assign(h.services.catalog.get(h.route.modelId)!, { id: exactRoute.model, provider: 'codex', engine: 'codex', model: 'gpt-6.3-astra' });
  Object.assign(h.route, { modelId: exactRoute.model, engine: 'codex', effort: 'high' });
  h.state.script = async input => {
    assert.deepEqual(input.exactRoute, exactRoute);
    assert.equal(typeof input.checkPlan, 'function');
    h.calls.push(input.model + '/' + input.effort);
    return { text: 'Ready', stop: 'done' };
  };
  const outcome = await h.run();
  assert.equal(outcome.status, 'done');
  assert.deepEqual(h.calls, ['gpt-6.3-astra/high']);
});

test('mismatched model, effort, engine or paid account: no engine or tool invocation', async () => {
  for (const change of [{ modelId: 'codex:other' }, { effort: 'low' }, { engine: 'codex' }, { paid: true }]) {
    const h = restricted();
    if (change.paid) h.account.plan = 'api';
    else Object.assign(h.route, change);
    const outcome = await h.run();
    assert.deepEqual(h.calls, []);
    assert.equal(outcome.status, 'failed');
    assert.match(h.services.runs.get('run_1')?.error ?? '', /exactly/);
    assert.deepEqual(h.contextCalls, []);
    assert.deepEqual(h.tools, []);
  }
});

test('brief and fork refuse a parent stand-in before any engine, context or tool call', async () => {
  for (const context of ['brief', 'fork'] as const) {
    const h = restricted();
    h.org.add({ ...h.tom, modelPolicy: {} });
    const exactRoute = { model: 'codex:gpt-6.3-astra', effort: 'high' as const };
    let requested;
    h.services.router.route = async request => { requested = request.exactRoute; return h.route; };
    const request = h.request({ split: {
      splitId: 'spl_guard', groupId: 'sgr_guard', idx: 1, of: 1, title: 'Review',
      parentRunId: 'parent', parentThread: 'main', context, firstTurn: true, exactRoute,
    } });
    const outcome = await new TurnExecutor(() => h.services).execute(request);
    assert.deepEqual(requested, exactRoute);
    assert.equal(outcome.status, 'failed');
    assert.match(h.services.runs.get('run_1')?.error ?? '', /exactly/);
    assert.deepEqual([h.calls, h.contextCalls, h.tools], [[], [], []]);
  }
});

test('an exhausted window without reset blocks at settlement, provider boundary and renewal', async () => {
  for (const phase of ['settled', 'wire', 'renew']) {
    const h = restricted();
    const exhaust = () => Object.assign(h.account, { extraUsage: true, limits: {
      windows: [{ name: '5h', windowMinutes: 300, usedPercent: 100 }], readAt: h.clock.now(),
    } });
    if (phase === 'settled') exhaust();
    h.state.script = async input => {
      if (phase === 'wire') exhaust();
      input.checkPlan!();
      h.calls.push(input.model);
      exhaust();
      return { text: '', stop: 'error', error: { code: 'internal', message: 'Session expired', details: { rebase: true } } };
    };
    const outcome = await h.run();
    assert.equal(outcome.status, 'failed');
    assert.equal(h.calls.length, phase === 'renew' ? 1 : 0, phase);
    assert.deepEqual(h.tools, []);
  }
});

test('session renewal rechecks eligibility after the first engine attempt', async () => {
  const h = restricted();
  h.state.script = async input => {
    h.calls.push(input.model);
    h.account.enabled = false;
    return { text: '', stop: 'error', error: { code: 'internal', message: 'Session expired', details: { rebase: true } } };
  };
  await h.run();
  assert.deepEqual(h.calls, ['claude-opus-5-5']);
});

test('a provider switch event cuts the attempt even if the engine then returns done', async () => {
  const h = restricted();
  let stopped = false;
  h.state.script = async input => {
    input.onEvent({ type: 'model', model: 'other', effort: 'medium' });
    stopped = input.signal.aborted;
    await input.callTool('tasks.create', {}, 'too-late');
    return { text: 'bad', stop: 'done' };
  };
  const outcome = await h.run();
  assert.equal(stopped, true);
  assert.deepEqual(h.tools, []);
  assert.equal(outcome.status, 'failed');
});

test('a mismatched failover after an included plan limit cannot dispatch', async () => {
  const h = restricted();
  let decisions = 0;
  h.services.router.route = async () => ++decisions === 1 ? h.route : { ...h.route, accountId: 'other', effort: 'low' };
  h.state.script = async input => {
    h.calls.push(input.model);
    return { text: '', stop: 'limit', error: { code: 'rate_limited', message: 'Usage limit reached.' } };
  };
  await h.run();
  assert.equal(decisions, 2);
  assert.deepEqual(h.calls, ['claude-opus-5-5']);
});
