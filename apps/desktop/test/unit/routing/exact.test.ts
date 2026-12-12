// Owns: immutable exact-route checks. Never: connects to providers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModelInfo } from '../../../src/shared/model/providers.ts';
import { mergeExact, validateExact, assertExactChoice } from '../../../src/runtime/routing/exact.ts';

const exact = { model: 'codex:gpt-6.3-astra', effort: 'high' } as const;
const models = [{ id: exact.model, provider: 'codex', model: 'gpt-6.3-astra', efforts: ['medium', 'high'] }] as ModelInfo[];

test('only canonical exact requests with supported effort; constraints can only narrow', () => {
  const locked = { ...exact, accountId: 'plan' };
  assert.deepEqual(validateExact(exact, models), exact);
  assert.deepEqual(mergeExact(locked, undefined, exact), locked);
  assert.ok(Object.isFrozen(mergeExact(exact)));
  assert.equal(mergeExact(undefined), undefined);
  for (const model of ['auto', 'cheap', 'same', 'strong', 'gpt-6.3-astra', 'codex:older']) {
    assert.throws(() => validateExact({ ...exact, model }, models));
    assert.throws(() => assertExactChoice(exact, model));
  }
  assert.throws(() => mergeExact(null as never));
  assert.throws(() => mergeExact({ ...exact, accountId: '' }));
  assert.throws(() => mergeExact(locked, { ...locked, accountId: 'other' }));
  assert.throws(() => mergeExact(exact, { ...exact, effort: 'medium' }));
  assert.throws(() => validateExact({ ...exact, effort: 'max' }, models));
  assert.throws(() => assertExactChoice(exact, undefined, 'medium'));
});
