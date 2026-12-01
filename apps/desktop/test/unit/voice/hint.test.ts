// Account identities are not transcription hints; no credentials or external services are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountTerms, withoutAccounts } from '../../../src/shared/voice/hint.ts';
import { vocabularyPrompt } from '../../../src/shared/voice/vocabulary.ts';
import { realtimeVocabulary } from '../../../src/runtime/calls/realtime/setup.ts';

test('hint terms normalize account addresses and literal labels without hiding short ordinary words', () => {
  assert.deepEqual(accountTerms([{ email: ' Maker.Person@example.test ', label: 'Lab (Maker)+' }, { email: 'me@example.test', label: 'PC' }]),
    ['maker.person@example.test', 'maker.person', 'lab (maker)+', 'me@example.test']);
  const terms = accountTerms([{ email: 'maker.person@example.test', label: 'Lab (Maker)+' }]);
  assert.equal(withoutAccounts('Keep MAKER.PERSON and LAB (MAKER)+ out; protect another@example.test too', terms), 'Keep and out; protect too');
  assert.equal(withoutAccounts('maker.personality stays', terms), 'maker.personality stays');
});

test('vocabulary drops accounts without changing the stored learned words', () => {
  const words = ['Maker', 'login@example.test', 'Project Zenith'];
  const original = [...words];
  assert.equal(vocabularyPrompt(words, 800, ['maker']), 'Project Zenith');
  assert.deepEqual(words, original);
});

test('realtime transcription vocabulary filters the same account labels and addresses', () => {
  const services = { settings: { get: () => ({ voice: { vocabulary: ['Login Label', 'member@example.test', 'Project Zenith'] } }) },
    accounts: { list: () => [{ label: 'Login Label', email: 'member@example.test' }] } };
  assert.equal(realtimeVocabulary(services as never), 'Project Zenith');
});
