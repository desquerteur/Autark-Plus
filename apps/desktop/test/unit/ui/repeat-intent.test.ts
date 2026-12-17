// #53: one deliberate confirmation per repeat, even if the click handler runs twice.
// Owns: these assertions. Never: real RPC or confirmation dialogs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatIntent } from '../../../src/ui/tasks/repeat-intent.ts';

test('a double click opens one prompt and cannot submit twice, including during the request', async () => {
  const intent = repeatIntent();
  let prompts = 0;
  let submissions = 0;
  const prompt = async () => { prompts++; return true; };
  const submit = async () => { submissions++; await intent(prompt, submit); };
  await Promise.all([intent(prompt, submit), intent(prompt, submit)]);
  assert.deepEqual([prompts, submissions], [1, 1]);
});

test('cancel creates nothing, a retry after a lost response keeps its key, a later repeat is new', async () => {
  const intent = repeatIntent();
  const keys: string[] = [];
  const submit = async (id: string) => { keys.push(id); };
  await intent(async () => false, submit);
  assert.equal(keys.length, 0);
  const yes = async () => true;
  await assert.rejects(intent(yes, async id => { keys.push(id); throw Error('offline'); }));
  await intent(yes, submit);
  await intent(yes, submit);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});
